import type { Address } from "viem";
import { FAMILIES, RECOGNISED_CODE, type Family, type FamilyRules } from "./appeal-families.ts";

/**
 * The pure appeal rules behind the losing side's deadline (appeal period) and the decision box (execution period), as
 * master's src/helpers/appeal-display.js (origin/master 6df637a) has them, with rulings and times as bigint (C13):
 * recognition from code hashes (families by code hash, never by address), the ruling an arbitrable applied, whether a
 * funding list confirms it, and the losing side's deadline. Chain reads: core/appeal-reads.ts.
 *
 * Exports and their consumers (spec; none is re-exported by core/index.ts):
 * - cloneTarget, isRecognisedProxy, familyOf: core/appeal-reads.ts recognition (timeline notice 06.9, decision box 06.12).
 * - appliedRuling, AppliedRuling, isReasonConfirmed: core/appeal-reads.ts readExecutedRuling (decision box 06.12).
 * - loserDeadline: core/appeal-reads.ts readLoserDeadline (timeline notice 06.9).
 */

const EIP1167_CLONE = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i;

const RULING_WORD = /^0x[0-9a-fA-F]{64}$/;

/** The address an EIP-1167 clone delegates to (lowercase), or undefined when the code is not exactly such a clone. */
export function cloneTarget(code: unknown): Address | undefined {
  if (typeof code !== "string") return undefined;
  const match = EIP1167_CLONE.exec(code);
  return match ? (`0x${(match[1] as string).toLowerCase()}` as Address) : undefined;
}

function own<T>(table: Readonly<Record<string, T>>, key: unknown): T | undefined {
  return typeof key === "string" && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Whether `codeHash` is a recognised upgradeable proxy's own code on this chain. */
export function isRecognisedProxy(chainId: number, codeHash: string): boolean {
  const known = RECOGNISED_CODE[chainId];
  return known !== undefined && own(known.proxies, codeHash) !== undefined;
}

/**
 * The family of an arbitrable from its code: the keccak256 of its code, of its clone target's code, or of its proxy
 * code plus the implementation in its EIP-1967 slot (lowercase `0x` + 40 hex). undefined when the code is not
 * recognised on this chain (a chain without a table recognises nothing).
 */
export function familyOf(
  chainId: number,
  code: { readonly codeHash?: string; readonly cloneTargetCodeHash?: string; readonly implementation?: string },
): Family | undefined {
  const known = RECOGNISED_CODE[chainId];
  if (known === undefined) return undefined;
  if (code.cloneTargetCodeHash) return own(known.cloneTargets, code.cloneTargetCodeHash);
  const proxy = own(known.proxies, code.codeHash);
  if (proxy) return code.implementation === proxy.implementation ? proxy.family : undefined;
  return own(known.code, code.codeHash);
}

/** The ruling the arbitrable applied, from the data of its Ruling logs, or why there is none. */
export type AppliedRuling =
  | { readonly ok: true; readonly applied: bigint }
  /** `no-ruling-log`: no log; `several-values`: logs with different values; `malformed-data`: data that is not
   * exactly one 32-byte word. */
  | { readonly ok: false; readonly reason: "no-ruling-log" | "several-values" | "malformed-data" };

/** Exactly one distinct value among the logs' data (each exactly `0x` + 64 hex digits), any uint256 (C14). */
export function appliedRuling(rulingData: readonly unknown[]): AppliedRuling {
  if (rulingData.some((data) => typeof data !== "string" || !RULING_WORD.test(data)))
    return { ok: false, reason: "malformed-data" };
  const values = new Set(rulingData.map((data) => BigInt(data as string)));
  const [only] = values;
  if (values.size === 1 && only !== undefined) return { ok: true, applied: only };
  return { ok: false, reason: values.size === 0 ? "no-ruling-log" : "several-values" };
}

/** The applied ruling won by default when it is the only ruling fully funded in the last round. */
export function isReasonConfirmed(fundedRulings: readonly bigint[], applied: bigint): boolean {
  return fundedRulings.length === 1 && fundedRulings[0] === applied;
}

interface DeadlineFacts {
  readonly family: Family;
  /** The live loserAppealPeriodMultiplier (basis points); required for the "multiplier" families. */
  readonly multiplier?: bigint;
  /** currentRuling(id) (C5). */
  readonly courtRuling: bigint;
  /** disputes(id).lastPeriodChange: the appeal period's start, seconds. */
  readonly lastPeriodChange: bigint;
  /** timesPerPeriod[3] of the dispute's current court, seconds. */
  readonly appealPeriodTime: bigint;
}

/**
 * Unix time (seconds) from which the losing side can no longer fund an appeal: funding is accepted strictly before it,
 * as the contracts check. null when every side has the same time: no shorter window, a ruling-0 case on an "all-full"
 * family, or a share of 10000 basis points or more. On "rta-winner" families a court ruling of 0 keeps the deadline
 * (it then applies to every ruling but 0). Throws only when a "multiplier" family comes without its multiplier.
 */
export function loserDeadline(input: DeadlineFacts): bigint | null {
  const rules: FamilyRules = FAMILIES[input.family];
  if (rules.loserWindow === "none" || (input.courtRuling === 0n && rules.rulingZero === "all-full")) return null;
  const share = rules.loserWindow === "half" ? 5000n : input.multiplier;
  if (share === undefined) throw new TypeError(`The ${input.family} deadline needs the live multiplier`);
  if (share >= 10000n) return null;
  return input.lastPeriodChange + (input.appealPeriodTime * share) / 10000n;
}
