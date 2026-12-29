// What a page takes for a vote: the data layer's hooks, and the parts of core that ask nothing of the wallet.
export { useVoteLock, useVoteSend } from "../../data/index.ts";
export { justificationRule, voteStatus } from "../../core/index.ts";
