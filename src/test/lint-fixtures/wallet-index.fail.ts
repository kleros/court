// A shipped file outside src/wallet reaching into its modules, statically and lazily.
export { createCoreWallet } from "../../wallet/adapter.ts";
export const loadSetup = () => import("../../wallet/setup.ts");
