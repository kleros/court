import { formatEther } from "viem";
import { pinakionAbi } from "./abis.ts";
import { isClaimChainId, snapshotManifest, type ClaimChainId } from "./claims.ts";
import { readClient } from "./client.ts";
import { contractAddress, type CourtConfig } from "./config.ts";
import { toHttpUrl } from "./ipfs.ts";

/**
 * The Courts card's APY badge (spec 04.2) by today's rule, with bounds (T29#3). Ethereum and Gnosis only (the chains
 * with reward snapshots); any other chain is `unsupported-chain`. Every value is a JS number and every step is today's
 * floating-point arithmetic in today's order, so the figure is the same to the last bit.
 *
 * - Month: the calendar month before the clock's month, in local time (the snapshot files are named by month); when
 *   neither chain's manifest has a file for it, the month before that. Both chains' files of that month count.
 * - lastMonthReward: Σ totalClaimable over those files. Supply: adjustedSupply of the Ethereum file; when that file has
 *   none (or 0), PNK's totalSupply() on Ethereum's read client.
 * - Total staked of the card's chain: klerosboard's tokenStaked for it, else averageTotalStaked of the chain's last
 *   manifest file. It must be above APY_MIN_TOTAL_STAKED PNK.
 * - Total staked of both chains: klerosboard's tokenStaked per chain, else averageTotalStaked of that chain's file of
 *   the month.
 * - APY = share × lastMonthReward × (1 + target − totalBoth / supply) / totalStaked × 12 × 100, share 0.1 on Gnosis and
 *   0.9 on Ethereum, target 0.33 + 0.002 per month since September 2025 (local time), at most 0.5.
 * - `unavailable` (never 0, never a guess): no month file; a file, the supply or a total staked that cannot be read or
 *   is not well-formed, including both sources of one chain's total staked; a total staked at or below the minimum; a
 *   result that is not a finite number above 0 and at most APY_MAX_PERCENT.
 * - Requests: the card's chain's total staked first (at or below the minimum nothing else is read); each file once
 *   (shared by the steps that need it), klerosboard once per chain, totalSupply only when needed; each GET and POST is
 *   abandoned after APY_FETCH_TIMEOUT_MS. A file or klerosboard answer is used only when 2xx and well-formed: amounts
 *   are {hex} of at most 32 bytes, tokenStaked a decimal integer.
 * The result names its chain: a page that has since moved to another chain drops it. Never rejects.
 */

/** Highest APY shown, in percent; above it the figure is `unavailable` (T29#3). */
export const APY_MAX_PERCENT = 1000;

/** The card's chain must have more PNK staked than this (today's Home gate). */
const APY_MIN_TOTAL_STAKED = 1_000_000;

/** Time limit of one file GET or klerosboard POST (T01#8). */
const APY_FETCH_TIMEOUT_MS = 30_000;

/** A GET or POST (default: fetch). Only `ok` and json() of the answer are used. */
export type ApyFetch = (
  url: string,
  init: {
    readonly method?: "POST";
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly ok: boolean; json(): Promise<unknown> }>;

export interface ApyOptions {
  readonly fetch?: ApyFetch;
  /** Time source of the month and the target, ms since the epoch read in local time; tests pass a fixed one. When
   * given, it is the only one: a time it does not give is `read-failed`. */
  readonly clock?: { now(): number };
  /** Per-request time limit; default APY_FETCH_TIMEOUT_MS. */
  readonly timeoutMs?: number;
  /** The manifest; default the bundled src/assets/snapshots.json. */
  readonly manifest?: unknown;
}

export type ApyUnavailableReason =
  /** Not Ethereum or Gnosis (testnets included). */
  | "unsupported-chain"
  /** Neither month has a file in the manifest. */
  | "no-month-file"
  /** An input could not be read, or is not well-formed (the manifest included). */
  | "read-failed"
  /** The card's chain has APY_MIN_TOTAL_STAKED PNK staked or less. */
  | "low-total-staked"
  /** NaN, infinite, 0 or less, or above APY_MAX_PERCENT. */
  | "out-of-range";

export type ApyResult =
  | { readonly status: "ok"; readonly chainId: ClaimChainId; readonly percent: number }
  | { readonly status: "unavailable"; readonly chainId: unknown; readonly reason: ApyUnavailableReason };

const KLEROSBOARD_QUERY = JSON.stringify({ query: "{ klerosCounters { tokenStaked } }" });

const UINT_HEX = /^0x[0-9a-fA-F]{1,64}$/;
const DECIMAL = /^\d{1,78}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A snapshot file's amounts, wei. */
interface MonthFile {
  readonly totalClaimable: bigint;
  /** Undefined when the file has none or it is not a well-formed amount (only a fallback needs it). */
  readonly averageTotalStaked?: bigint;
  /** Undefined when the file has none. */
  readonly adjustedSupply?: bigint;
}

class Unavailable {
  readonly reason: ApyUnavailableReason;
  constructor(reason: ApyUnavailableReason) {
    this.reason = reason;
  }
}

/** An {hex} amount; undefined when it is not one. */
function hexAmount(value: unknown): bigint | undefined {
  return isRecord(value) && typeof value.hex === "string" && UINT_HEX.test(value.hex) ? BigInt(value.hex) : undefined;
}

/** A snapshot file's amounts; a file without a well-formed totalClaimable, or with an adjustedSupply that is not
 * empty and not well-formed, is not one. */
function monthFile(json: unknown): MonthFile {
  if (!isRecord(json)) throw new Unavailable("read-failed");
  const totalClaimable = hexAmount(json.totalClaimable);
  if (totalClaimable === undefined) throw new Unavailable("read-failed");
  const supplyField = json.adjustedSupply;
  const supplyHex = isRecord(supplyField) ? supplyField.hex : undefined;
  const adjustedSupply = supplyHex === undefined || supplyHex === "" ? undefined : hexAmount(supplyField);
  if (supplyHex !== undefined && supplyHex !== "" && adjustedSupply === undefined) throw new Unavailable("read-failed");
  const averageTotalStaked = hexAmount(json.averageTotalStaked);
  return {
    totalClaimable,
    ...(averageTotalStaked === undefined ? {} : { averageTotalStaked }),
    ...(adjustedSupply === undefined ? {} : { adjustedSupply }),
  };
}

/** The month before `date`'s, in local time, as the file names write it. */
function previousMonth(date: Date): { readonly year: string; readonly month: string } {
  const current = date.getMonth();
  const month = current === 0 ? 12 : current;
  const year = current === 0 ? date.getFullYear() - 1 : date.getFullYear();
  return { year: String(year), month: month < 10 ? `0${month}` : String(month) };
}

interface FileEntry {
  readonly entry: string;
  readonly gnosis: boolean;
}

function filesOfMonth(entries: readonly string[], { year, month }: { year: string; month: string }): FileEntry[] {
  const names = [`snapshot-${year}-${month}.json`, `xdai-snapshot-${year}-${month}.json`];
  return entries
    .filter((entry) => names.some((name) => entry.endsWith(`/${name}`)))
    .map((entry) => ({ entry, gnosis: entry.includes("/xdai-snapshot-") }));
}

/** The previous month's files of both chains, else the month before's. */
function monthFiles(entries: readonly string[], now: Date): FileEntry[] {
  const previous = previousMonth(now);
  const files = filesOfMonth(entries, previous);
  if (files.length > 0) return files;
  return filesOfMonth(entries, previousMonth(new Date(Number(previous.year), Number(previous.month) - 1, 1)));
}

/** 0.33 + 0.002 per month since September 2025 (local time), at most 0.5. */
function stakingTarget(now: Date): number {
  const start = new Date(2025, 8, 1);
  let months = (now.getFullYear() - start.getFullYear()) * 12;
  months -= start.getMonth();
  months += now.getMonth();
  months = months <= 0 ? 0 : months;
  const target = 0.33 + months * 0.002;
  return target > 0.5 ? 0.5 : target;
}

/** PNK as a JS number, as today's code converts wei. */
const pnk = (wei: bigint) => Number(formatEther(wei));

/** One request's JSON answer; rejects on a failure, a non-2xx answer or the time limit. */
async function getJson(
  fetchFn: ApyFetch,
  url: string,
  init: { readonly method?: "POST"; readonly headers?: Readonly<Record<string, string>>; readonly body?: string },
  timeoutMs: number,
): Promise<unknown> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("time limit")), timeoutMs);
  });
  const answer = (async () => {
    const response = await fetchFn(url, { ...init, signal: stop.signal });
    if (response.ok !== true) throw new Error("not 2xx");
    return response.json();
  })();
  answer.catch(() => undefined);
  try {
    return await Promise.race([answer, limit]);
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

/** The APY of `chainId`'s Courts card; never rejects. */
export async function readApy(config: CourtConfig, chainId: unknown, options: ApyOptions = {}): Promise<ApyResult> {
  try {
    if (!isClaimChainId(chainId)) return { status: "unavailable", chainId, reason: "unsupported-chain" };
    const percent = await apyOf(config, chainId, options);
    return Number.isFinite(percent) && percent > 0 && percent <= APY_MAX_PERCENT
      ? { status: "ok", chainId, percent }
      : { status: "unavailable", chainId, reason: "out-of-range" };
  } catch (error) {
    return { status: "unavailable", chainId, reason: error instanceof Unavailable ? error.reason : "read-failed" };
  }
}

async function apyOf(config: CourtConfig, chainId: ClaimChainId, options: ApyOptions): Promise<number> {
  const fetchFn: ApyFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : APY_FETCH_TIMEOUT_MS;
  const ms: unknown = options.clock === undefined ? Date.now() : options.clock.now();
  const now = new Date(typeof ms === "number" ? ms : Number.NaN);
  if (Number.isNaN(now.getTime())) throw new Unavailable("read-failed");
  const ethereumManifest = snapshotManifest(1, options.manifest);
  const gnosisManifest = snapshotManifest(100, options.manifest);
  if (!ethereumManifest.ok || !gnosisManifest.ok) throw new Unavailable("read-failed");
  const entries = { 1: ethereumManifest.entries, 100: gnosisManifest.entries };
  const files = monthFiles(
    [...entries[1], ...entries[100]].map(({ entry }) => entry),
    now,
  );
  if (files.length === 0) throw new Unavailable("no-month-file");

  const fetched = new Map<string, Promise<MonthFile>>();
  const file = (entry: string): Promise<MonthFile> => {
    let read = fetched.get(entry);
    if (read === undefined) {
      const url = toHttpUrl(config, entry);
      read = (url === undefined ? Promise.reject(new Error("no URL")) : getJson(fetchFn, url, {}, timeoutMs)).then(
        monthFile,
      );
      read.catch(() => undefined);
      fetched.set(entry, read);
    }
    return read;
  };
  /** klerosboard's tokenStaked, wei; undefined when it has no klerosboard or the answer is not usable. */
  const tokenStaked = async (chain: ClaimChainId): Promise<bigint | undefined> => {
    const url = config.klerosboardUrls?.[chain];
    if (url === undefined) return undefined;
    try {
      const answer = await getJson(
        fetchFn,
        url,
        { method: "POST", headers: { Accept: "*/*", "Content-Type": "application/json" }, body: KLEROSBOARD_QUERY },
        timeoutMs,
      );
      const counters = isRecord(answer) && isRecord(answer.data) ? answer.data.klerosCounters : undefined;
      const value = Array.isArray(counters) && isRecord(counters[0]) ? counters[0].tokenStaked : undefined;
      return typeof value === "string" && DECIMAL.test(value) ? BigInt(value) : undefined;
    } catch {
      return undefined;
    }
  };
  /** averageTotalStaked of a file, wei. */
  const averageStaked = async (entry: string | undefined): Promise<bigint> => {
    const staked = entry === undefined ? undefined : (await file(entry)).averageTotalStaked;
    if (staked === undefined) throw new Unavailable("read-failed");
    return staked;
  };

  // The card's chain first: with too little staked there is no figure, and nothing else is read.
  const board = { [chainId]: await tokenStaked(chainId) } as Partial<Record<ClaimChainId, bigint>>;
  const totalStaked = pnk(board[chainId] ?? (await averageStaked(entries[chainId].at(-1)?.entry)));
  if (!(totalStaked > APY_MIN_TOTAL_STAKED)) throw new Unavailable("low-total-staked");

  const other: ClaimChainId = chainId === 1 ? 100 : 1;
  const [month, otherBoard] = await Promise.all([
    Promise.all(files.map(async ({ entry, gnosis }) => ({ gnosis, data: await file(entry) }))),
    tokenStaked(other),
  ]);
  board[other] = otherBoard;
  const lastMonthReward = pnk(month.reduce((sum, { data }) => sum + data.totalClaimable, 0n));
  let supply: number | null = null;
  for (const { gnosis, data } of month)
    if (!gnosis && data.adjustedSupply !== undefined) supply = pnk(data.adjustedSupply);
  if (!supply) supply = pnk(await totalSupply(config));

  const ethereumStaked = pnk(board[1] ?? (await averageStaked(files.find((f) => !f.gnosis)?.entry)));
  const gnosisStaked = pnk(board[100] ?? (await averageStaked(files.find((f) => f.gnosis)?.entry)));
  const share = chainId === 100 ? 0.1 : 0.9;
  const target = stakingTarget(now);
  const totalStakedAllChains = ethereumStaked + gnosisStaked;
  const stakedRate = totalStakedAllChains / supply;
  const chainReward = share * lastMonthReward * (1 + target - stakedRate);
  return (chainReward / totalStaked) * 12 * 100;
}

/** PNK's totalSupply() on Ethereum, wei. */
async function totalSupply(config: CourtConfig): Promise<bigint> {
  try {
    return await readClient(config, 1).readContract({
      address: contractAddress(config, 1, "pinakion"),
      abi: pinakionAbi,
      functionName: "totalSupply",
    });
  } catch {
    throw new Unavailable("read-failed");
  }
}
