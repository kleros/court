// A page that sends a vote itself, past the data layer's send hook: core's send, its search for a committed vote, and a
// session of its own, whose lock knows no other press.
export { submitVote } from "../../core/index.ts";
export { recoverCommittedVote } from "../../core/index.ts";
export { createVoteSession } from "../../core/index.ts";
