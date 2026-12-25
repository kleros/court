// A page that starts a stake send itself, past the data layer's send hook: core's send, its late watch, and a press's
// observer.
export { sendStake } from "../../core/index.ts";
export { watchStakeReceipt } from "../../core/index.ts";
export { observeSend } from "../../wallet/index.ts";
