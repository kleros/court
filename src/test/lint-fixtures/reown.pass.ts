// The chain definition from viem, which is not Reown, statically and lazily.
export { mainnet } from "viem/chains";
export const loadChains = () => import("viem/chains");
