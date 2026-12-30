import { courtChainIds, isCourtChainId, type CaseGroup, type CourtChainId } from "../core/index.ts";

/** The largest case number a contract can hold: 2^256 - 1. */
const MAX_CASE_ID = 2n ** 256n - 1n;

/** Decimal digits without a leading zero; 78 digits is the length of 2^256 - 1. */
const CASE_ID = /^(?:0|[1-9]\d{0,77})$/;

/**
 * The case number a URL segment names, or undefined: plain decimal digits without a leading zero, at most 2^256 - 1. A
 * case link with `0156`, `0x1` or `1e3` names no case, so no read is made for it.
 */
export function parseCaseId(segment: string): bigint | undefined {
  if (!CASE_ID.test(segment)) return undefined;
  const id = BigInt(segment);
  return id <= MAX_CASE_ID ? id : undefined;
}

/**
 * The court chain a URL's first segment names, compared as text with the chain ids, so `01`, `1.0` and ` 1` name none.
 * The one check of a URL's chain: the route table's `:chain` matches any segment.
 */
export function courtChainOfSegment(segment: string | undefined): CourtChainId | undefined {
  return courtChainIds.find((chainId) => String(chainId) === segment);
}

/** A chain id in a path the app builds: anything but a court chain is a programming error, never a URL. */
function chainSegment(chainId: CourtChainId): string {
  if (typeof chainId !== "number" || !isCourtChainId(chainId)) throw new RangeError("A path needs a court chain.");
  return String(chainId);
}

function caseSegment(caseId: bigint): string {
  if (typeof caseId !== "bigint" || caseId < 0n || caseId > MAX_CASE_ID)
    throw new RangeError("A case path needs a case number between 0 and 2^256 - 1.");
  return caseId.toString();
}

/** The largest court id a contract can hold: courts are uint96. */
const MAX_COURT_ID = 2n ** 96n - 1n;

/** Decimal digits without a leading zero; 29 digits is the length of 2^96 - 1. */
const COURT_ID = /^(?:0|[1-9]\d{0,28})$/;

/** The query parameter of Join a Court that names the picked court. */
const COURT_PARAM = "court";

/**
 * The court a URL's `court` parameter names, or undefined: plain decimal digits without a leading zero, at most
 * 2^96 - 1, so `023`, `-1` and `1e3` name none and no read is made for them.
 */
export function courtParam(search: string): bigint | undefined {
  const value = new URLSearchParams(search).get(COURT_PARAM);
  if (value === null || !COURT_ID.test(value)) return undefined;
  const id = BigInt(value);
  return id <= MAX_COURT_ID ? id : undefined;
}

/** `search` without the court parameter; byte for byte when it has none, else re-serialized. */
export function withoutCourtParam(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has(COURT_PARAM)) return search;
  params.delete(COURT_PARAM);
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}

/** `search` with the court parameter naming `courtId`, in its place when it had one, else last; re-serialized. */
export function withCourtParam(search: string, courtId: bigint): string {
  const params = new URLSearchParams(search);
  params.set(COURT_PARAM, courtSegment(courtId));
  return `?${params.toString()}`;
}

function courtSegment(courtId: bigint): string {
  if (typeof courtId !== "bigint" || courtId < 0n || courtId > MAX_COURT_ID)
    throw new RangeError("A court path needs a court id between 0 and 2^96 - 1.");
  return courtId.toString();
}

/** The tab of My Cases that `search` names; Vote Pending when it names none. */
export function casesTab(search: string): CaseGroup {
  const tab = new URLSearchParams(search).get("tab");
  return tab === "active" || tab === "closed" ? tab : "vote-pending";
}

/** The app's pages, built from a court chain, a parsed case number and a parsed court id only. */
export const paths = Object.freeze({
  home: (chainId: CourtChainId) => `/${chainSegment(chainId)}/`,
  courts: (chainId: CourtChainId) => `/${chainSegment(chainId)}/courts`,
  /** Join a Court, on `courtId` when one is given. */
  joinCourt: (chainId: CourtChainId, courtId?: bigint) =>
    `/${chainSegment(chainId)}/courts/join${courtId === undefined ? "" : withCourtParam("", courtId)}`,
  /** My Cases, on `tab` when one is given. */
  cases: (chainId: CourtChainId, tab?: CaseGroup) =>
    `/${chainSegment(chainId)}/cases${tab === undefined ? "" : `?tab=${tab}`}`,
  case: (chainId: CourtChainId, caseId: bigint) => `/${chainSegment(chainId)}/cases/${caseSegment(caseId)}`,
  tokens: (chainId: CourtChainId) => `/${chainSegment(chainId)}/tokens`,
  convertPnk: (chainId: CourtChainId) => `/${chainSegment(chainId)}/convert-pnk`,
});

/** The query alias other Kleros apps still put in links to a chain. */
const LEGACY_CHAIN_PARAM = "requiredChainId";

/** The legacy parameter's court chain, read with parseInt (`100abc` is 100); undefined for any other value. */
export function legacyChainParam(search: string): CourtChainId | undefined {
  const value = new URLSearchParams(search).get(LEGACY_CHAIN_PARAM);
  if (value === null) return undefined;
  const chainId = Number.parseInt(value, 10);
  return isCourtChainId(chainId) ? chainId : undefined;
}

export function hasLegacyChainParam(search: string): boolean {
  return new URLSearchParams(search).has(LEGACY_CHAIN_PARAM);
}

/** `search` without the legacy parameter; byte for byte when it has none, else re-serialized. */
export function withoutLegacyChainParam(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has(LEGACY_CHAIN_PARAM)) return search;
  params.delete(LEGACY_CHAIN_PARAM);
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
}
