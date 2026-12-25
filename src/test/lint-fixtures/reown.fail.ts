// A shipped file outside src/wallet importing Reown, statically and lazily.
export { mainnet } from "@reown/appkit/networks";
export const loadNetworks = () => import("@reown/appkit/networks");
