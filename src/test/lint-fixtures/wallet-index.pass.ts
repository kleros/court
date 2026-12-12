// The same through the wallet layer's index, statically and lazily.
export { createCoreWallet } from "../../wallet/index.ts";
export const loadWallet = () => import("../../wallet/index.ts");
