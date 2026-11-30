import type { Hex } from "viem";
import type { AnswerOptions } from "./answer-format.ts";
import { commitHash, type StoredShape } from "./vote-secrets.ts";

/**
 * Finding the value behind an on-chain commit when this browser has none stored that matches (C8, C20, P4, D-34,
 * M-A1, D-13, D-05), and the reveal groups of P11. Every value tried is a ruling <= numberOfChoices (M-A1); the
 * options' own answers come first (they order the search and give a value its stored form, C16):
 * - 0 (Refuse to Arbitrate), for every type (C20);
 * - each reserved answer of the options (P4);
 * - single-select: the options' rulings;
 * - multiple-select: the sets of ticked options, the empty set = ruling 1 ("None of the options", D-34), at most
 *   RECOVERY_MASK_LIMIT sets;
 * - then every other ruling up to numberOfChoices, or up to RECOVERY_MASK_LIMIT when numberOfChoices is above it,
 *   whatever the options offer, loaded or not (D-13, D-05: the case file loaded at reveal time may list fewer options
 *   than the one the commit was made against).
 * Hashes run in chunks with a pause between them (the page stays responsive). A search "covers" the commits when it
 * tried every ruling 0..numberOfChoices: then no match, over options that were loaded, means the vote cannot be
 * recovered in this browser (C5 row). Above the bound a commit the search does not find is entered again by the
 * juror (core/vote.ts checks it against the commit before any transaction), never "cannot be recovered". Options that
 * count as not loaded (loadedOptions) only order the search: a commit it does not find is `no-case-file`.
 *
 * Exports and the screens that use them (spec):
 * - RECOVERY_MASK_LIMIT: the vote panel's re-entry notice (07.3).
 * - RevealGroup, RecoveredValue: core/vote.ts results (recoverCommittedVote, reveal plans), the panel's per-group
 *   status (07.3).
 * - Internal to core (not re-exported by core/index.ts): searchCommits, resolveRevealGroups, loadedOptions
 *   (core/vote.ts).
 */

/** C8: multiple-select sets tried at most (2^16: every set of up to 16 options); D-13: every ruling up to
 * numberOfChoices is tried, up to this one when numberOfChoices is above it. */
export const RECOVERY_MASK_LIMIT = 65_536;

/** Hashes between two pauses. */
const CHUNK = 1024;

export interface RecoveredValue {
  readonly ruling: bigint;
  /** The stored form for this kind of value (C16). */
  readonly shape: StoredShape;
}

/** The inputs whose values are stored as 0x + 64 hex (C16); any other value is stored as decimal text. */
const HEX_INPUTS: ReadonlySet<string> = new Set(["multiple-select", "uint", "datetime", "hash"]);

/** The values tried for these options (their own answers first, see the module comment), and whether they are every
 * ruling 0..numberOfChoices. */
function candidates(
  options: AnswerOptions | undefined,
  numberOfChoices: bigint,
): { list: Iterable<RecoveredValue>; complete: boolean } {
  const bounded = (ruling: bigint) => ruling <= numberOfChoices;
  const every = numberOfChoices <= BigInt(RECOVERY_MASK_LIMIT);
  // The last ruling of the range tried after the options' answers.
  const last = every ? numberOfChoices : BigInt(RECOVERY_MASK_LIMIT);
  const shape: StoredShape =
    options !== undefined && options.input !== null && HEX_INPUTS.has(options.input) ? "hex" : "decimal";
  function* answers(): Generator<RecoveredValue> {
    yield { ruling: 0n, shape: "decimal" };
    if (options === undefined) return;
    for (const reserved of options.reserved)
      if (bounded(reserved.ruling)) yield { ruling: reserved.ruling, shape: "decimal" };
    if (options.input === "single-select")
      for (const option of options.options)
        if (bounded(option.ruling)) yield { ruling: option.ruling, shape: "decimal" };
    if (options.input === "multiple-select") {
      const sets = 1n << BigInt(options.options.length);
      const reachable = sets < numberOfChoices ? sets : numberOfChoices;
      const count = reachable < BigInt(RECOVERY_MASK_LIMIT) ? reachable : BigInt(RECOVERY_MASK_LIMIT);
      for (let mask = 0n; mask < count; mask++) yield { ruling: mask + 1n, shape: "hex" };
    }
  }
  function* values(): Generator<RecoveredValue> {
    // Only rulings the range reaches are kept: the set stays within the bound whatever the options list.
    const tried = new Set<bigint>();
    for (const value of answers()) {
      if (value.ruling <= last) tried.add(value.ruling);
      yield value;
    }
    for (let ruling = 1n; ruling <= last; ruling++) if (!tried.has(ruling)) yield { ruling, shape };
  }
  return { list: values(), complete: every };
}

/**
 * The options a search counts as the case file's: undefined for absent options and for a single-select with no titles
 * and no reserved answer (the ruling options of the tamper notice and of a Reality lookup that derived nothing,
 * core/casefile.ts), which offer nothing but Refuse to Arbitrate: a commit a search under them does not find is
 * `no-case-file`, never `not-recoverable`.
 */
export function loadedOptions(rulingOptions: unknown, options: AnswerOptions): AnswerOptions | undefined {
  if (rulingOptions === undefined || rulingOptions === null) return undefined;
  const placeholder =
    options.input === "single-select" && options.options.length === 0 && options.reserved.length === 0;
  return placeholder ? undefined : options;
}

export interface RecoverySearch {
  /** The value found per commit (key: the commit in lowercase). */
  readonly found: ReadonlyMap<string, RecoveredValue>;
  /** The values tried were every ruling 0..numberOfChoices (D-13). */
  readonly complete: boolean;
}

/**
 * Tries the values above against `commits` with `salt` (commitHash) until every commit is found or the values run
 * out, pausing every 1024 hashes. `options` undefined = no case file loaded: Refuse, then every ruling up to
 * numberOfChoices (up to the bound when numberOfChoices is above it).
 */
export async function searchCommits(params: {
  readonly commits: readonly Hex[];
  readonly salt: Hex;
  readonly options: AnswerOptions | undefined;
  readonly numberOfChoices: bigint;
  readonly pause: () => Promise<void>;
}): Promise<RecoverySearch> {
  const wanted = new Set(params.commits.map((commit) => commit.toLowerCase()));
  const found = new Map<string, RecoveredValue>();
  const { list, complete } = candidates(params.options, params.numberOfChoices);
  let hashed = 0;
  for (const value of list) {
    if (found.size === wanted.size) break;
    const hash = commitHash(value.ruling, params.salt);
    if (hash.ok && wanted.has(hash.commit) && !found.has(hash.commit)) found.set(hash.commit, value);
    if (++hashed % CHUNK === 0) await params.pause();
  }
  return { found, complete };
}

/** A reveal group (P11): seats sharing one on-chain commit, and the value that reveals them, or why there is none. */
export interface RevealGroup {
  readonly commit: Hex;
  readonly voteIDs: readonly bigint[];
  /** `stored`: the stored vote matches the commit (C4); `search`: found by the search. */
  readonly value?:
    { readonly ruling: bigint; readonly source: "stored" } | (RecoveredValue & { readonly source: "search" });
  /** Why no value: `not-recoverable` (every ruling 0..numberOfChoices tried, the options loaded: cannot be recovered
   * in this browser), `re-entry-needed` (numberOfChoices above the search bound and the value not among those tried:
   * the juror enters the answer again), `no-case-file` (options not loaded, loadedOptions). */
  readonly reason?: "not-recoverable" | "re-entry-needed" | "no-case-file";
}

/**
 * A value for each group: the stored vote when it is <= numberOfChoices and matches the group's commit (C4: a stored
 * vote that matches no commit is not used), else the search. One search covers every group.
 */
export async function resolveRevealGroups(params: {
  readonly groups: readonly { readonly commit: Hex; readonly voteIDs: readonly bigint[] }[];
  readonly salt: Hex;
  readonly stored: bigint | undefined;
  readonly options: AnswerOptions | undefined;
  readonly numberOfChoices: bigint;
  readonly pause: () => Promise<void>;
}): Promise<RevealGroup[]> {
  const storedCommit =
    params.stored !== undefined && params.stored <= params.numberOfChoices
      ? commitHash(params.stored, params.salt)
      : undefined;
  const matchesStored = (commit: Hex) => storedCommit?.ok === true && storedCommit.commit === commit.toLowerCase();
  const searched = params.groups.filter((group) => !matchesStored(group.commit));
  const search =
    searched.length > 0
      ? await searchCommits({
          commits: searched.map((group) => group.commit),
          salt: params.salt,
          options: params.options,
          numberOfChoices: params.numberOfChoices,
          pause: params.pause,
        })
      : undefined;
  return params.groups.map((group) => {
    const base = { commit: group.commit, voteIDs: [...group.voteIDs] };
    if (matchesStored(group.commit) && params.stored !== undefined)
      return { ...base, value: { ruling: params.stored, source: "stored" as const } };
    const value = search?.found.get(group.commit.toLowerCase());
    if (value !== undefined) return { ...base, value: { ...value, source: "search" as const } };
    const reason =
      params.options === undefined ? "no-case-file" : search?.complete ? "not-recoverable" : "re-entry-needed";
    return { ...base, reason };
  });
}
