import { courtChainIds, isCourtChainId, type CourtChainId } from "../core/index.ts";

/** The largest case number a contract can hold: 2^256 - 1. */
const MAX_CASE_ID = 2n ** 256n - 1n;

/** Decimal digits without a leading zero; 78 digits is the length of 2^256 - 1. */
const CASE_ID = /^(?:0|[1-9][0-9]{0,77})$/;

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

/** The app's pages, built from a court chain and a parsed case number only. */
export const paths = Object.freeze({
  home: (chainId: CourtChainId) => `/${chainSegment(chainId)}/`,
  courts: (chainId: CourtChainId) => `/${chainSegment(chainId)}/courts`,
  cases: (chainId: CourtChainId) => `/${chainSegment(chainId)}/cases`,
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
