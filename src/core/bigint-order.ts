/** Sort order for bigints, which `Array.prototype.sort` would otherwise compare as text. */
export function compareBigInt(a: bigint, b: bigint): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** A sorted copy of `ids`, lowest first. */
export const ascending = (ids: readonly bigint[]): bigint[] => [...ids].sort(compareBigInt);
