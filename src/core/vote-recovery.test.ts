// @vitest-environment node
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { answerOptions, parseRuling } from "./answer-format.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import { RECOVERY_MASK_LIMIT, resolveRevealGroups, searchCommits } from "./vote-recovery.ts";
import { commitHash } from "./vote-secrets.ts";

const MAX = (1n << 256n) - 1n;
const salt = voteOracle.recovery[0]?.salt as Hex;
const SINGLE = { type: "single-select", titles: ["Yes", "No", "Maybe"] };
const noPause = async () => {};
const commitOf = (ruling: bigint, saltValue: Hex = salt) => {
  const hash = commitHash(ruling, saltValue);
  if (!hash.ok) throw new Error("hash");
  return hash.commit;
};

/** numberOfChoices as such disputes carry it: the option count, or 2^titles for a multiple-select. */
function boundOf(rulingOptions: { type: string; titles: readonly string[] }): bigint {
  return rulingOptions.type === "multiple-select"
    ? 1n << BigInt(rulingOptions.titles.length)
    : BigInt(rulingOptions.titles.length);
}

describe("recovery search (C8) against master's search on the same commit and salt", () => {
  const rows = voteOracle.recovery.map((row) => ({
    ...row,
    options: answerOptions(row.rulingOptions, { reality: false }),
    bound: boundOf(row.rulingOptions as never),
  }));

  it.each(rows.map((row) => [row.label, row]))("finds the value master finds: %s", async (_label, row) => {
    const search = await searchCommits({
      commits: [row.commit as Hex],
      salt: row.salt as Hex,
      options: row.options,
      numberOfChoices: row.bound,
      pause: noPause,
    });
    const master = parseRuling(row.found);
    expect(master.ok).toBe(true);
    expect(search.found.get(row.commit.toLowerCase())?.ruling).toBe(master.ok ? master.ruling : -1n);
    expect(search.complete).toBe(true);
  });

  it('finds 0 for the value "", which hashes as the uint 0, as master\'s search does (C20)', async () => {
    const row = rows.find((candidate) => candidate.label === 'single-select, value "" (hashes as 0)');
    expect(row?.found).toBe(0);
    const search = await searchCommits({
      commits: [row?.commit as Hex],
      salt,
      options: row?.options,
      numberOfChoices: 3n,
      pause: noPause,
    });
    expect(search.found.get((row?.commit as string).toLowerCase())).toEqual({ ruling: 0n, shape: "decimal" });
  });

  it("also finds a reserved answer, and Refuse in a multiple-select (P4)", async () => {
    const reserved = answerOptions(
      { ...SINGLE, reserved: { [`0x${"F".repeat(64)}`]: "Too soon" } },
      { reality: false },
    );
    const multi = answerOptions({ type: "multiple-select", titles: ["A", "B", "C", "D"] }, { reality: false });
    for (const [options, ruling, bound] of [
      [reserved, MAX, MAX],
      [multi, 0n, 16n],
    ] as const) {
      const search = await searchCommits({
        commits: [commitOf(ruling)],
        salt,
        options,
        numberOfChoices: bound,
        pause: noPause,
      });
      expect(search.found.get(commitOf(ruling))?.ruling).toBe(ruling);
    }
  });

  it("finds a reserved answer whose key is written with leading zeros past 78 characters", async () => {
    // web3 1.5.2 soliditySha3(key text, salt) of this key and salt: the commit of the key's uint 5.
    const key = `${"0".repeat(78)}5`;
    const saltAb = `0x${"ab".repeat(32)}` as Hex;
    const commit = "0xb1f163b5920ce729516953d63120cdbe5f816f173bc73dda35c64087921c56f0";
    expect(commitOf(5n, saltAb)).toBe(commit);
    const options = answerOptions({ ...SINGLE, reserved: { [key]: "Other" } }, { reality: false });
    const search = await searchCommits({
      commits: [commit],
      salt: saltAb,
      options,
      numberOfChoices: 5n,
      pause: noPause,
    });
    expect(search.found.get(commit)).toEqual({ ruling: 5n, shape: "decimal" });
    expect(search.complete).toBe(true);
  });

  it("finds nothing above numberOfChoices (M-A1)", async () => {
    const options = answerOptions(SINGLE, { reality: false });
    const search = await searchCommits({ commits: [commitOf(4n)], salt, options, numberOfChoices: 3n, pause: noPause });
    expect(search.found.size).toBe(0);
    expect(search.complete).toBe(true);
  });

  it("stores single-select values in decimal and multiple-select sets in 0x + 64 hex (C16)", async () => {
    const multi = rows.find((candidate) => candidate.label === "multiple-select, ticked [B,D]");
    const search = await searchCommits({
      commits: [multi?.commit as Hex],
      salt,
      options: multi?.options,
      numberOfChoices: 16n,
      pause: noPause,
    });
    expect(search.found.get((multi?.commit as string).toLowerCase())).toEqual({ ruling: 11n, shape: "hex" });
  });
});

describe("recovery bounds (C8)", () => {
  const titles = (count: number) => Array.from({ length: count }, (_, index) => `option ${index}`);

  it("tries every set up to 2^16, then stops: a set past the bound is left to re-entry", async () => {
    const options = answerOptions({ type: "multiple-select", titles: titles(17) }, { reality: false });
    const inside = commitOf(BigInt(RECOVERY_MASK_LIMIT)); // mask 2^16 - 1
    const outside = commitOf(BigInt(RECOVERY_MASK_LIMIT) + 1n); // mask 2^16
    let pauses = 0;
    const search = await searchCommits({
      commits: [inside, outside],
      salt,
      options,
      numberOfChoices: 1n << 17n,
      pause: async () => {
        pauses++;
      },
    });
    expect(search.found.get(inside)?.ruling).toBe(BigInt(RECOVERY_MASK_LIMIT));
    expect(search.found.has(outside)).toBe(false);
    expect(search.complete).toBe(false);
    expect(pauses).toBe(64);
  });

  it("covers a multiple-select fully when numberOfChoices keeps the sets within the bound", async () => {
    const options = answerOptions({ type: "multiple-select", titles: titles(40) }, { reality: false });
    const search = await searchCommits({
      commits: [commitOf(1000n)],
      salt,
      options,
      numberOfChoices: 1000n,
      pause: noPause,
    });
    expect(search.complete).toBe(true);
    expect(search.found.get(commitOf(1000n))?.ruling).toBe(1000n);
  });

  it("tries only Refuse and reserved answers for typed answers: re-entry", async () => {
    const options = answerOptions({ type: "uint", precision: 0, reserved: { "5": "Five" } }, { reality: false });
    const search = await searchCommits({
      commits: [commitOf(5n), commitOf(6n), commitOf(0n)],
      salt,
      options,
      numberOfChoices: MAX,
      pause: noPause,
    });
    expect([...search.found.values()].map((value) => value.ruling).sort()).toEqual([0n, 5n]);
    expect(search.complete).toBe(false);
  });

  it("tries only Refuse with no case file loaded", async () => {
    const search = await searchCommits({
      commits: [commitOf(0n), commitOf(1n)],
      salt,
      options: undefined,
      numberOfChoices: 3n,
      pause: noPause,
    });
    expect([...search.found.values()]).toEqual([{ ruling: 0n, shape: "decimal" }]);
    expect(search.complete).toBe(false);
  });

  it("covers Refuse-only options and unsupported types fully", async () => {
    for (const rulingOptions of [{ type: "uint", precision: 99 }, { type: "bool" }]) {
      const search = await searchCommits({
        commits: [commitOf(1n)],
        salt,
        options: answerOptions(rulingOptions, { reality: false }),
        numberOfChoices: 3n,
        pause: noPause,
      });
      expect(search).toEqual({ found: new Map(), complete: true });
    }
  });
});

describe("reveal groups (P11, C4)", () => {
  const options = answerOptions({ type: "single-select", titles: ["Yes", "No", "Maybe"] }, { reality: false });

  it("uses the stored vote for the group whose commit it matches, and searches the others", async () => {
    const groups = await resolveRevealGroups({
      groups: [
        { commit: commitOf(2n), voteIDs: [0n, 3n] },
        { commit: commitOf(1n), voteIDs: [5n] },
      ],
      salt,
      stored: 2n,
      options,
      numberOfChoices: 3n,
      pause: noPause,
    });
    expect(groups).toEqual([
      { commit: commitOf(2n), voteIDs: [0n, 3n], value: { ruling: 2n, source: "stored" } },
      { commit: commitOf(1n), voteIDs: [5n], value: { ruling: 1n, shape: "decimal", source: "search" } },
    ]);
  });

  it("does not use a stored vote that matches no commit (another chain or round): the search finds the value", async () => {
    const [group] = await resolveRevealGroups({
      groups: [{ commit: commitOf(3n), voteIDs: [1n] }],
      salt,
      stored: 1n,
      options,
      numberOfChoices: 3n,
      pause: noPause,
    });
    expect(group?.value).toEqual({ ruling: 3n, shape: "decimal", source: "search" });
  });

  it("does not use a stored vote above numberOfChoices", async () => {
    const [group] = await resolveRevealGroups({
      groups: [{ commit: commitOf(7n), voteIDs: [1n] }],
      salt,
      stored: 7n,
      options,
      numberOfChoices: 3n,
      pause: noPause,
    });
    expect(group).toEqual({ commit: commitOf(7n), voteIDs: [1n], reason: "not-recoverable" });
  });

  it("names why a group has no value: not recoverable, re-entry needed, no case file", async () => {
    const unknown = `0x${"cd".repeat(32)}` as Hex;
    const run = (opts: Parameters<typeof resolveRevealGroups>[0]["options"]) =>
      resolveRevealGroups({
        groups: [{ commit: unknown, voteIDs: [2n] }],
        salt,
        stored: undefined,
        options: opts,
        numberOfChoices: 3n,
        pause: noPause,
      });
    expect((await run(options))[0]?.reason).toBe("not-recoverable");
    expect((await run(answerOptions({ type: "hash" }, { reality: false })))[0]?.reason).toBe("re-entry-needed");
    expect((await run(undefined))[0]?.reason).toBe("no-case-file");
  });
});
