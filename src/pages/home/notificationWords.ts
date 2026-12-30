import { stakeTokenId, type NotificationFilter, type NotificationRow } from "../../core/index.ts";
import { formatAmountUpTo, nativeUnit } from "../../ui/index.ts";

/** The card's lists, each with the word that picks it. */
export const FILTERS: readonly (readonly [NotificationFilter, string])[] = [
  ["all", "All"],
  ["draw", "Draws"],
  ["payout", "Payouts"],
  ["appeal", "Appeals"],
  ["to-vote", "Still to vote on"],
];

/** What a list without a row says; one that is not `whole` may still have some. */
export function emptyWords(filter: NotificationFilter, whole: boolean): string {
  if (!whole) return "No notifications found so far.";
  return filter === "all" ? "You have no notifications" : "No notifications of this kind.";
}

/** What a notification says. */
export function rowWords(row: NotificationRow): string {
  const id = row.disputeId.toString();
  switch (row.kind) {
    case "draw":
      return `Congratulations! You have been drawn as a juror on case #${id}.`;
    case "appeal":
      return `Case #${id} has been appealed.`;
    case "payout": {
      // The figures of the case's own result, as its page shows them.
      const coin = `${nativeUnit(row.chainId).symbol}: ${formatAmountUpTo(row.ethAmount, 4, true)}`;
      const token = `${stakeTokenId(row.chainId)}: ${formatAmountUpTo(row.tokenAmount, 0, true)}`;
      return `Case #${id} was executed. ${coin}, ${token}.`;
    }
  }
}
