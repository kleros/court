/** The kinds of read the app caches; each page adds the kinds it reads. */
export type QueryKind =
  | "native-balance"
  | "pnk-balance"
  | "contract-wallet"
  | "juror"
  | "court-stake"
  | "court-params"
  | "policy-uri"
  | "court-tree"
  | "court-tree-levels"
  | "policy"
  | "staking"
  | "tokens"
  | "cases"
  | "my-cases"
  | "rewards"
  | "voting-performance"
  | "notifications"
  | "case-title"
  | "apy"
  | "email-settings"
  | "case"
  | "case-rounds"
  | "case-header"
  | "case-file"
  | "period-lengths"
  | "court-path"
  | "court-hidden-votes"
  | "case-evidence"
  | "evidence-file"
  | "votes"
  | "case-ruling"
  | "round-counts"
  | "round-reasons"
  | "round-cause"
  | "applied-ruling"
  | "losing-side"
  | "first-court";

/** A key part: chain ids and indices as numbers, case numbers and amounts as decimal strings. */
type KeyPart = string | number;

/**
 * Every query key: `["court", kind, chain, account or "none", ...ids]`. Every input that changes the answer is in the
 * key, so an answer for one subject (an account, a chain) is never shown for another: a late answer lands in its own
 * subject's entry. The account is lowercased, so one address in two spellings is one subject.
 */
export function queryKey(
  kind: QueryKind,
  chainId: number,
  account: string | undefined,
  ...ids: readonly (KeyPart | bigint)[]
): readonly KeyPart[] {
  return [
    "court",
    kind,
    chainId,
    account?.toLowerCase() ?? "none",
    ...ids.map((id) => (typeof id === "bigint" ? id.toString() : id)),
  ];
}
