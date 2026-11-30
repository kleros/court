import type { Hex } from "viem";
import type { AnswerOptions } from "./answer-format.ts";
import { commitHash, type StoredShape } from "./vote-secrets.ts";

/**
 * Finding the value behind an on-chain commit when this browser has none stored that matches (C8, C20, P4, D-34,
 * M-A1), and the reveal groups of P11. The values tried, all with ruling <= numberOfChoices (M-A1):
 * - 0 (Refuse to Arbitrate), for every type (C20);
 * - each reserved answer of the options (P4);
 * - single-select: options 1..min(numberOfChoices, titles);
 * - multiple-select: every set of ticked options with ruling <= numberOfChoices, the empty set = ruling 1 ("None of
 *   the options", D-34), at most RECOVERY_MASK_LIMIT sets, in chunks with a pause between them (the page stays
 *   responsive);
 * - uint, datetime, hash: nothing beyond the above (the juror enters the answer again; core/vote.ts checks it against
 *   the commit before any transaction).
 * A search "covers" the options when it tried every answer they offer: then no match means the vote cannot be
 * recovered in this browser (C5 row); otherwise the juror enters the answer again.
 *
 * Exports and the screens that use them (spec):
 * - RECOVERY_MASK_LIMIT: the vote panel's re-entry notice (07.3).
 * - RevealGroup, RecoveredValue: core/vote.ts results (recoverCommittedVote, reveal plans), the panel's per-group
 *   status (07.3).
 * - Internal to core (not re-exported by core/index.ts): searchCommits, resolveRevealGroups (core/vote.ts).
 */

/** C8: multiple-select sets tried at most (2^16: every set of up to 16 options). */
export const RECOVERY_MASK_LIMIT = 65_536;

/** Hashes between two pauses. */
const CHUNK = 1024;

export interface RecoveredValue {
  readonly ruling: bigint;
  /** The stored form for this kind of value (C16). */
  readonly shape: StoredShape;
}

/** The values tried for these options, and whether they cover every answer the options offer. */
function candidates(
  options: AnswerOptions | undefined,
  numberOfChoices: bigint,
): { list: Iterable<RecoveredValue>; complete: boolean } {
  const bounded = (ruling: bigint) => ruling <= numberOfChoices;
  const fixed: RecoveredValue[] = [{ ruling: 0n, shape: "decimal" }];
  if (options === undefined) return { list: fixed, complete: false };
  for (const reserved of options.reserved)
    if (bounded(reserved.ruling)) fixed.push({ ruling: reserved.ruling, shape: "decimal" });
  if (options.input === null) return { list: fixed, complete: true };
  if (options.input === "single-select") {
    for (const option of options.options)
      if (bounded(option.ruling)) fixed.push({ ruling: option.ruling, shape: "decimal" });
    return { list: fixed, complete: true };
  }
  if (options.input !== "multiple-select") return { list: fixed, complete: false };
  const sets = 1n << BigInt(options.options.length);
  const reachable = sets < numberOfChoices ? sets : numberOfChoices;
  const count = reachable < BigInt(RECOVERY_MASK_LIMIT) ? reachable : BigInt(RECOVERY_MASK_LIMIT);
  function* masks(): Generator<RecoveredValue> {
    yield* fixed;
    for (let mask = 0n; mask < count; mask++) yield { ruling: mask + 1n, shape: "hex" };
  }
  return { list: masks(), complete: reachable <= BigInt(RECOVERY_MASK_LIMIT) };
}

export interface RecoverySearch {
  /** The value found per commit (key: the commit in lowercase). */
  readonly found: ReadonlyMap<string, RecoveredValue>;
  /** The values tried cover every answer the options offer (C8). */
  readonly complete: boolean;
}

/**
 * Tries the values above against `commits` with `salt` (commitHash) until every commit is found or the values run
 * out, pausing every 1024 hashes. `options` undefined = no case file loaded: only Refuse is tried.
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
  /** Why no value: `not-recoverable` (the search covered every answer: cannot be recovered in this browser),
   * `re-entry-needed` (beyond the search bound, or a typed answer), `no-case-file` (options not loaded). */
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
